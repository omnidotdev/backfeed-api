# @omnidotdev/backfeed-api

## 0.1.1

### Patch Changes

- [#104](https://github.com/omnidotdev/backfeed-api/pull/104) [`b9655f0`](https://github.com/omnidotdev/backfeed-api/commit/b9655f08b9a190710eface346782cd70c0fafc68) Thanks [@coopbri](https://github.com/coopbri)! - The API no longer checks a feature flag for maintenance mode, and `FLAGS_API_HOST` / `FLAGS_CLIENT_KEY` are no longer read. Maintenance mode is now switched on at the platform edge, which serves the maintenance page without reaching the API

## 0.1.0

### Minor Changes

- [#138](https://github.com/omnidotdev/backfeed-api/pull/138) [`c4dfb64`](https://github.com/omnidotdev/backfeed-api/commit/c4dfb644ae1040af04d750d91167c1e140405e94) Thanks [@coopbri](https://github.com/coopbri)! - "Download your data" now includes Backfeed. Your archive lists the feedback you posted, your votes, comments, and reactions on any board, plus your personal workspace's projects, feedback, statuses, tags, and incoming signals. Attached images and videos are listed by type and size; open the post in Backfeed to download them.

- [#137](https://github.com/omnidotdev/backfeed-api/pull/137) [`298e28c`](https://github.com/omnidotdev/backfeed-api/commit/298e28c92417dcceea344847bffb3c1330568cf9) Thanks [@coopbri](https://github.com/coopbri)! - GraphQL lists are now capped at 100 rows per request: a `first` or `last` over 100 is refused (fetch more with `after: pageInfo.endCursor`), and a list queried with neither returns its first 100 rows instead of the whole table. The query cost limit now prices every list at the rows it reads, including a `first` passed as a variable, which it used to count as one row; the default limit moves from 6,000 to 410,000 to match.

### Patch Changes

- [#122](https://github.com/omnidotdev/backfeed-api/pull/122) [`c5fe843`](https://github.com/omnidotdev/backfeed-api/commit/c5fe843b7afa61d6e2915fc56c9b635805dce714) Thanks [@coopbri](https://github.com/coopbri)! - The production build now runs in production mode, so API errors no longer include internal details and GraphQL runs without development overhead

- [#127](https://github.com/omnidotdev/backfeed-api/pull/127) [`1f579a8`](https://github.com/omnidotdev/backfeed-api/commit/1f579a89773ba4d7a1f6981caa35a73562c92e81) Thanks [@coopbri](https://github.com/coopbri)! - AI triage no longer spends the workspace's included AI allowance embedding blank feedback, and a malformed or zero embedding from the gateway now falls back to lexical dedupe instead of being stored on the signal or folded into a cluster

- [#132](https://github.com/omnidotdev/backfeed-api/pull/132) [`b4555c9`](https://github.com/omnidotdev/backfeed-api/commit/b4555c994082395cf1410511353716b6aa7196bb) Thanks [@coopbri](https://github.com/coopbri)! - Plan changes keep clearing a workspace's cached Backfeed limits: the limit check and the plan change handler now derive the cached entry from one shared key, with a test that fails if either side changes it alone.

- [#130](https://github.com/omnidotdev/backfeed-api/pull/130) [`0311a5e`](https://github.com/omnidotdev/backfeed-api/commit/0311a5ecf94322d7d03623284f93ed815045b580) Thanks [@coopbri](https://github.com/coopbri)! - Entitlement updates from Aether are no longer throttled. A delivery to `/webhooks/entitlements` that carries its signature and a body of at most 64KB is exempt from the per-IP rate limit, so a burst of deliveries from the event worker no longer fails with 429 and leaves plan changes waiting on retries. A request without a signature is refused before its body is read, and every other request, including any to that route with no signature or a larger body, keeps its limit.

- [#123](https://github.com/omnidotdev/backfeed-api/pull/123) [`858f3df`](https://github.com/omnidotdev/backfeed-api/commit/858f3dfcd28995be171a1d4e1dc633e8bdaf7444) Thanks [@coopbri](https://github.com/coopbri)! - Workspaces without a provisioned plan now get the advertised Free limits: up to 2 projects and 50 comments per post

- [#118](https://github.com/omnidotdev/backfeed-api/pull/118) [`0e47601`](https://github.com/omnidotdev/backfeed-api/commit/0e476015d357ccebd45936ecd4278ce327e07472) Thanks [@coopbri](https://github.com/coopbri)! - Security: votes, comments and posts can only be created as yourself, and their author can no longer be changed afterwards. Internal authorization sync, reference and clustering records are no longer exposed to GraphQL clients.

- [#136](https://github.com/omnidotdev/backfeed-api/pull/136) [`443374a`](https://github.com/omnidotdev/backfeed-api/commit/443374a45d41961e86e0848e1690288631242e26) Thanks [@coopbri](https://github.com/coopbri)! - GraphQL queries refused for being too expensive or too deep now really get the readable limit error in production (the previous fix only covered the unbundled dev server).

- [#134](https://github.com/omnidotdev/backfeed-api/pull/134) [`9cae22e`](https://github.com/omnidotdev/backfeed-api/commit/9cae22ea47d1f87798cf4ca371997aa6997c2ec0) Thanks [@coopbri](https://github.com/coopbri)! - GraphQL queries are no longer rejected as too expensive or too deep just for being written with fragments: a fragment now counts the same as the fields it selects

- [#135](https://github.com/omnidotdev/backfeed-api/pull/135) [`b9e442e`](https://github.com/omnidotdev/backfeed-api/commit/b9e442e22d926932b19f55245e9dce439854074d) Thanks [@coopbri](https://github.com/coopbri)! - GraphQL queries refused for being too expensive or too deep now get a readable error naming the limit instead of a generic 500 "Unexpected error".

- [#131](https://github.com/omnidotdev/backfeed-api/pull/131) [`3a7b406`](https://github.com/omnidotdev/backfeed-api/commit/3a7b4064a79996847418a4b4922ba627a07ca82a) Thanks [@coopbri](https://github.com/coopbri)! - A workspace's plan change now applies to its Backfeed limits as soon as the billing service reports it, instead of after up to five minutes. Other workspaces keep their cached limits.

- [#140](https://github.com/omnidotdev/backfeed-api/pull/140) [`3f632c3`](https://github.com/omnidotdev/backfeed-api/commit/3f632c32700bfe39629895306b694199eea54f6d) Thanks [@coopbri](https://github.com/coopbri)! - Only admins can set a post's status. A new post from anyone else must start in its project's default status, authors can no longer change the status of their own posts, and a post can no longer be given another workspace's status

- [#125](https://github.com/omnidotdev/backfeed-api/pull/125) [`0229627`](https://github.com/omnidotdev/backfeed-api/commit/0229627d913dedba457b38aba7b7207d132dd60e) Thanks [@coopbri](https://github.com/coopbri)! - `updateProject` now refuses a patch that changes a project's `organizationId` ("Projects cannot be moved to another workspace"). Previously the permission check covered only the project's current workspace, so a project could be moved into a workspace the caller does not belong to and past that workspace's project limit. A patch that repeats the current workspace is still accepted

- [#128](https://github.com/omnidotdev/backfeed-api/pull/128) [`32dca8c`](https://github.com/omnidotdev/backfeed-api/commit/32dca8cf0c4b36090cc2f27754be36bb25417800) Thanks [@coopbri](https://github.com/coopbri)! - Plan limits and features are read correctly whatever form the billing service sends them in.

- [#129](https://github.com/omnidotdev/backfeed-api/pull/129) [`8017c6e`](https://github.com/omnidotdev/backfeed-api/commit/8017c6e839bfda60feb2e6d1d60c3ecd828cf7ef) Thanks [@coopbri](https://github.com/coopbri)! - A plan limit the billing service sends in a form that is not a limit no longer counts as unlimited; the plan default applies instead.

- [#119](https://github.com/omnidotdev/backfeed-api/pull/119) [`dbb6aa7`](https://github.com/omnidotdev/backfeed-api/commit/dbb6aa79ef80416e7604a2254b04bd014ebd0ffb) Thanks [@coopbri](https://github.com/coopbri)! - Stop writing users' email addresses to the logs: email sends log only the recipient count and message id, by moving to `@omnidotdev/providers` v0.2.0.

- [#126](https://github.com/omnidotdev/backfeed-api/pull/126) [`c24298d`](https://github.com/omnidotdev/backfeed-api/commit/c24298dad25872cfb5a2039ed59e08e254f7dcf3) Thanks [@coopbri](https://github.com/coopbri)! - Status-change emails now link to the feedback post and to the account settings page where status-update emails can be turned off.

- [#139](https://github.com/omnidotdev/backfeed-api/pull/139) [`9e13cc2`](https://github.com/omnidotdev/backfeed-api/commit/9e13cc24fbae8c661835c5e80d1d4f63d14dd1c4) Thanks [@coopbri](https://github.com/coopbri)! - Stop recording GraphQL inputs and results in traces and logs

- [#124](https://github.com/omnidotdev/backfeed-api/pull/124) [`3f08dba`](https://github.com/omnidotdev/backfeed-api/commit/3f08dba1135dc59985699995d0b12c6b8ff7c691) Thanks [@coopbri](https://github.com/coopbri)! - Every plan now includes unlimited members and admins. Workspaces without a provisioned plan are no longer limited to 5 members and 1 admin

- [#133](https://github.com/omnidotdev/backfeed-api/pull/133) [`741cbae`](https://github.com/omnidotdev/backfeed-api/commit/741cbaef6b31d1768caad3fc01fb503d744af681) Thanks [@coopbri](https://github.com/coopbri)! - Signed-out or expired sign-ins now stop working within 30 seconds instead of staying accepted until the next restart. A sign-in verified in the last 5 minutes keeps working while Omni sign-in is briefly unavailable
