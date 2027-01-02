# @omnidotdev/backfeed-api

## 0.2.0

### Minor Changes

- [#163](https://github.com/omnidotdev/backfeed-api/pull/163) [`cb54425`](https://github.com/omnidotdev/backfeed-api/commit/cb54425b3e5ed057e3fe25761953721662bf8381) Thanks [@coopbri](https://github.com/coopbri)! - Comments and images that don't pass Omni's content check now say so plainly, with a next step and a support contact.

- [#174](https://github.com/omnidotdev/backfeed-api/pull/174) [`d845568`](https://github.com/omnidotdev/backfeed-api/commit/d8455681afac7d2eac3e298e08c7c97522063eb9) Thanks [@coopbri](https://github.com/coopbri)! - Send feedback into a project's private inbox from any website or app with the project's feedback key. Workspace admins can then add it to the board or dismiss it.

- [#175](https://github.com/omnidotdev/backfeed-api/pull/175) [`9451ad0`](https://github.com/omnidotdev/backfeed-api/commit/9451ad0040bbeb8fdec3f30753ca98f924a401fd) Thanks [@coopbri](https://github.com/coopbri)! - New and edited posts are now checked for abusive language before they reach the board, as comments already were. Feedback sent in private is kept, and marked in the inbox when it may be offensive.

- [#175](https://github.com/omnidotdev/backfeed-api/pull/175) [`9451ad0`](https://github.com/omnidotdev/backfeed-api/commit/9451ad0040bbeb8fdec3f30753ca98f924a401fd) Thanks [@coopbri](https://github.com/coopbri)! - The feedback widget can now find ideas already on your public board when someone sends an idea, so they can vote instead of adding a repeat.

### Patch Changes

- [#148](https://github.com/omnidotdev/backfeed-api/pull/148) [`3132cae`](https://github.com/omnidotdev/backfeed-api/commit/3132cae5e2e3fe029766a28348e7df98e0c91f21) Thanks [@coopbri](https://github.com/coopbri)! - Creates can no longer make rows for another user or point them at another workspace. `createAttachment` now requires the caller as the uploader and a file from the caller's own uploads, and `updateAttachment` no longer accepts `storageKey`. `createProjectStatusConfig` and `changePostStatus` only accept the workspace's own statuses, a reply must be on the same post as its parent comment, and `ingestSignal` only routes to the workspace's own projects. Posts no longer accept `duplicateOfId` or `clusterId`, which signal promotion sets. `createUser` is refused, since accounts are created at sign-in.

- [#169](https://github.com/omnidotdev/backfeed-api/pull/169) [`86ac616`](https://github.com/omnidotdev/backfeed-api/commit/86ac616452a79c87fe04685270be0bc8d5d5b907) Thanks [@coopbri](https://github.com/coopbri)! - When an Omni account is deleted, Backfeed now remembers the deletion, so the account's user is not created again afterwards. The account a user belongs to can no longer be changed with `updateUser`.

- [#158](https://github.com/omnidotdev/backfeed-api/pull/158) [`2732975`](https://github.com/omnidotdev/backfeed-api/commit/2732975feca042fd63648f320317b0b1985dc888) Thanks [@coopbri](https://github.com/coopbri)! - Removes the unused Enterprise tier, which no Backfeed plan offers.

- [#171](https://github.com/omnidotdev/backfeed-api/pull/171) [`3a5ea0f`](https://github.com/omnidotdev/backfeed-api/commit/3a5ea0fb559e38df20eda11efc3b111bd8b92daf) Thanks [@coopbri](https://github.com/coopbri)! - A user's email and username now come only from their Omni account and can no longer be set with `updateUser`. The name and avatar can still be updated.

- [#170](https://github.com/omnidotdev/backfeed-api/pull/170) [`366013c`](https://github.com/omnidotdev/backfeed-api/commit/366013c6b3cfaec26e0a843144fa88cc43ab7974) Thanks [@coopbri](https://github.com/coopbri)! - When something unexpected goes wrong, Backfeed now answers with a short generic message. Messages that say what to fix are unchanged.

- [#152](https://github.com/omnidotdev/backfeed-api/pull/152) [`0ba0d9d`](https://github.com/omnidotdev/backfeed-api/commit/0ba0d9dc37761ccb8d3b4f0700dd276de4051429) Thanks [@coopbri](https://github.com/coopbri)! - Security: dependency update. The GraphQL server now runs GraphQL Yoga 5, the version the API is built and tested against, instead of an older copy with an unpatched dependency advisory. Errors for malformed or invalid GraphQL requests now include an error code (`extensions.code`)

- [#145](https://github.com/omnidotdev/backfeed-api/pull/145) [`a10de04`](https://github.com/omnidotdev/backfeed-api/commit/a10de045f276b35ee10af0fbb4ed27b65b3c434d) Thanks [@coopbri](https://github.com/coopbri)! - People's email addresses are no longer visible to other users or to anyone without an account. You can still see your own. Looking up, filtering or sorting users by email is no longer possible

- [#176](https://github.com/omnidotdev/backfeed-api/pull/176) [`0000634`](https://github.com/omnidotdev/backfeed-api/commit/00006341485b8fca38b5b35f4053f4157f72e9a8) Thanks [@coopbri](https://github.com/coopbri)! - Out-of-office replies and other automatic emails are no longer saved as feedback. One email sent to two projects now reaches both

- [#173](https://github.com/omnidotdev/backfeed-api/pull/173) [`a8f9dcb`](https://github.com/omnidotdev/backfeed-api/commit/a8f9dcb82b7b44f363549c6a3f0b2ca177d1cb93) Thanks [@coopbri](https://github.com/coopbri)! - A brief sign-in service outage no longer reads as being signed out.

- [#155](https://github.com/omnidotdev/backfeed-api/pull/155) [`2b3a72f`](https://github.com/omnidotdev/backfeed-api/commit/2b3a72f45ba395aa6c1b678fcd11126083369832) Thanks [@coopbri](https://github.com/coopbri)! - When a comment or reply is not allowed, posting it now says so instead of showing a generic error.

- [#154](https://github.com/omnidotdev/backfeed-api/pull/154) [`70f1106`](https://github.com/omnidotdev/backfeed-api/commit/70f11061c21817b2c708634dae7d0cea5931933f) Thanks [@coopbri](https://github.com/coopbri)! - Notifications about a post on a private project now only reach people who are still members of the workspace that owns it. Someone who upvoted, reported, commented on or was mentioned in a private post while a member no longer gets status emails or in-app notifications about it after leaving, and notifications they already had about it are hidden from their notification list and unread count. If membership cannot be checked, private posts send no notifications rather than risk reaching a former member. Public projects are unchanged.

- [#149](https://github.com/omnidotdev/backfeed-api/pull/149) [`6849ad0`](https://github.com/omnidotdev/backfeed-api/commit/6849ad066fcc436d0c8803fb9c106004dc7df08b) Thanks [@coopbri](https://github.com/coopbri)! - Private projects are now private. A project with public visibility turned off, and everything in it (posts, comments, votes, reactions, tags, links, statuses, the status timeline, attachments and signals), can only be read by members of the workspace that owns it. Anyone else, signed in or not, gets nothing back, and duplicate suggestions no longer match a private project's posts. Public projects are unchanged. Filtering or sorting users and statuses by their related posts, comments, votes, reactions, attachments, signals or status changes is no longer possible.

- [#156](https://github.com/omnidotdev/backfeed-api/pull/156) [`237d939`](https://github.com/omnidotdev/backfeed-api/commit/237d93971b4bf918633cf42e44d11204d33414b9) Thanks [@coopbri](https://github.com/coopbri)! - Projects now register with the authorization service through their workspace, in the shape it accepts, instead of a link it refused. Failed registrations waiting in the retry queue are resent in the new shape, and `bun authz:retry-dead` puts records that ran out of retries back in line.

- [#162](https://github.com/omnidotdev/backfeed-api/pull/162) [`f3fc049`](https://github.com/omnidotdev/backfeed-api/commit/f3fc049b5c4862bbfe0966fada5914defa71a92c) Thanks [@coopbri](https://github.com/coopbri)! - GraphQL requests that repeat the same fragments many times are now priced quickly, so they can no longer slow the API down.

- [#161](https://github.com/omnidotdev/backfeed-api/pull/161) [`eaeea6e`](https://github.com/omnidotdev/backfeed-api/commit/eaeea6e78c5b5cd4375bdb7d554dd15f21c3f838) Thanks [@coopbri](https://github.com/coopbri)! - Backfeed now accepts only EdDSA-signed sign-in tokens, matching Omni's identity service, and rate limits use the client address the proxy recorded, so they can't be dodged by rewriting forwarded headers.

- [#153](https://github.com/omnidotdev/backfeed-api/pull/153) [`01dde43`](https://github.com/omnidotdev/backfeed-api/commit/01dde431c0ee720447a2b1fa431d4e20bb35bd05) Thanks [@coopbri](https://github.com/coopbri)! - Server logs and traces no longer include error messages from failed requests or lost database connections.

- [#151](https://github.com/omnidotdev/backfeed-api/pull/151) [`58567a4`](https://github.com/omnidotdev/backfeed-api/commit/58567a43a68deac0586f29b1264d276b245691d0) Thanks [@coopbri](https://github.com/coopbri)! - Content moderation sends `SAY_LESS_API_KEY` to Say Less in the `x-api-key` header, so moderation keeps working once Say Less requires API keys. A warning is logged on boot when `SAY_LESS_URL` is set without a key

- [#147](https://github.com/omnidotdev/backfeed-api/pull/147) [`5a8d933`](https://github.com/omnidotdev/backfeed-api/commit/5a8d933d9facc9d05235e4833517b8a05370dca0) Thanks [@coopbri](https://github.com/coopbri)! - Updates can no longer move a row to another workspace, project, post or owner. `projectId` is gone from the project link, tag, status config and post update inputs. `statusTemplateId` is gone from the status config update input, and `organizationId` from the status template update input. `postId`, `parentId` and `commentId` are gone from the comment, attachment, vote and reaction update inputs, and `userId` from the attachment update input. A failed authorization sync is now retried instead of dropped, and project create and delete keep their authorization tuples in sync.

- [#160](https://github.com/omnidotdev/backfeed-api/pull/160) [`7bc5ed8`](https://github.com/omnidotdev/backfeed-api/commit/7bc5ed8b2200b22c6379fe235890cdcab4770796) Thanks [@coopbri](https://github.com/coopbri)! - Backfeed now records requests made with sign-in tokens issued for other apps. Nothing is refused yet.

- [#150](https://github.com/omnidotdev/backfeed-api/pull/150) [`8a4d7b1`](https://github.com/omnidotdev/backfeed-api/commit/8a4d7b135b0fa6f2974c269cfa55cc8b72367b64) Thanks [@coopbri](https://github.com/coopbri)! - Signals, the clusters built from them, and each project's inbound email key are now visible only to members of the project's workspace, on public projects too. A signal holds raw feedback, such as an inbound email's body and sender, and the key is the project's inbound address. `projectByInboundEmailKey` is gone, and projects can no longer be filtered or sorted by the key, or filtered or sorted by their signals and clusters. Posting, commenting, voting, reacting, tagging and attaching files on a private project now require membership in its workspace; public projects keep accepting these from anyone signed in. The authorization tuple export at `/authz/tuples` now requires the authorization service key in `x-service-key`.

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
