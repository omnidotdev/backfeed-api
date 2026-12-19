/**
 * Environment variables.
 */
export const {
  NODE_ENV,
  PORT = 4000,
  // https://stackoverflow.com/a/68578294
  HOST = "0.0.0.0",
  DATABASE_URL,
  PROTECT_ROUTES,
  CHECKOUT_SUCCESS_URL,
  AUTH_BASE_URL,
  // Comma-separated audiences a JWT access token must carry (defaults to
  // https://api.backfeed.omni.dev). Opaque tokens carry none and are checked
  // by userinfo
  AUTH_AUDIENCE,
  // Comma-separated OAuth client ids of Backfeed's own sign-in clients. An
  // opaque token from any other client is logged or refused (see
  // AUTH_AUDIENCE_MODE). Unset accepts opaque tokens from any client
  AUTH_CLIENT_IDS,
  // `log` (default) accepts a token issued for another API or client and logs
  // it; `enforce` refuses it
  AUTH_AUDIENCE_MODE,
  GRAPHQL_MAX_COMPLEXITY_COST,
  CORS_ALLOWED_ORIGINS,
  BILLING_BYPASS_ORG_IDS,
  BILLING_BASE_URL,
  BILLING_SERVICE_API_KEY,
  BILLING_WEBHOOK_SECRET,
  // AuthZ (PDP)

  AUTHZ_API_URL,
  AUTHZ_SERVICE_KEY,
  // Vortex (durable event sync)
  VORTEX_API_URL,
  VORTEX_AUTHZ_WEBHOOK_SECRET,
  /** Vortex event streaming API key */
  VORTEX_API_KEY,
  // Auth webhook
  AUTH_WEBHOOK_SECRET,
  // Meilisearch (unified search)
  MEILISEARCH_URL,
  MEILISEARCH_MASTER_KEY,
  // Object storage (feedback attachments)
  S3_BUCKET,
  S3_REGION,
  S3_ENDPOINT,
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
  /** Override base URL for public object URLs (e.g. a CDN in front of the bucket) */
  S3_PUBLIC_BASE_URL,
  // Synapse AI gateway (AI triage embeddings: semantic dedupe + clustering),
  // product-scoped keys billed to the workspace. When unset, the brain falls
  // back to lexical (pg_trgm) dedupe and clustering is off.
  /** Gateway base URL (root; the client appends `/v1/embeddings`) */
  SYNAPSE_BASE_URL,
  /** Provisioning API base URL (api.synapse, not the gateway) */
  SYNAPSE_API_URL,
  /** Fleet gateway secret authorizing managed-key provisioning */
  SYNAPSE_GATEWAY_SECRET,
  // Inbound email ingestion (Herald -> webhook). Messages to <project-key>@<domain>
  // become signals; disabled when either is unset.
  HERALD_WEBHOOK_SECRET,
  INBOUND_EMAIL_DOMAIN,
  // Outbound notifications (Herald). Used to email reporters/voters when a post's
  // status changes; disabled (noop send) when unset.
  HERALD_API_URL,
  HERALD_API_KEY,
  HERALD_DEFAULT_FROM,
  // Content moderation (Say Less). When unset, moderation is a noop (content
  // always allowed).
  SAY_LESS_URL,
  // Key Say Less identifies this service by, sent as `x-api-key`
  SAY_LESS_API_KEY,
  // Image moderation (See Less). When unset, image moderation is a noop. URL of
  // the See Less service plus the API key it authenticates callers with.
  SEE_LESS_API_URL,
  SEE_LESS_API_KEY,
  // Public base URL of this API (e.g. https://api.backfeed.omni.dev). Used to
  // build absolute attachment URLs served through the media proxy route.
  PUBLIC_API_URL,
} = process.env;

export const isDevEnv = NODE_ENV === "development";
export const isProdEnv = NODE_ENV === "production";
export const protectRoutes = isProdEnv || PROTECT_ROUTES === "true";
export const hasBilling = !!BILLING_BASE_URL;

/** Whether search indexing is enabled */
export const isSearchEnabled = !!MEILISEARCH_URL && !!MEILISEARCH_MASTER_KEY;

/** Whether object storage (real attachment uploads) is configured */
export const isStorageEnabled = !!S3_BUCKET;

/** Whether AI triage embeddings are configured (else lexical fallback) */
export const isEmbeddingEnabled =
  !!SYNAPSE_BASE_URL && !!SYNAPSE_API_URL && !!SYNAPSE_GATEWAY_SECRET;

/** Whether inbound email ingestion is configured */
export const isEmailIngestionEnabled =
  !!HERALD_WEBHOOK_SECRET && !!INBOUND_EMAIL_DOMAIN;

/** Whether content moderation (Say Less) is configured */
export const isModerationEnabled = !!SAY_LESS_URL;

/** Whether image moderation (See Less) is configured */
export const isImageModerationEnabled = !!SEE_LESS_API_URL;

/** Whether outbound email notifications (Herald) are configured */
export const isNotificationsEnabled =
  !!HERALD_API_URL && !!HERALD_API_KEY && !!HERALD_DEFAULT_FROM;

/**
 * Bearer key Gatekeeper presents to `GET /account-export/:userId` when it
 * builds a person's "Download your data" archive. Read at request time; unset
 * refuses every export.
 */
export const accountExportServiceKey = (): string | undefined =>
  process.env.ACCOUNT_EXPORT_SERVICE_KEY;

// Startup warnings for optional integrations
if (!BILLING_BASE_URL)
  console.warn("BILLING_BASE_URL not set, billing disabled");
if (!AUTHZ_API_URL)
  console.warn("AUTHZ_API_URL not set, authorization disabled");
if (!VORTEX_API_URL)
  console.warn("VORTEX_API_URL not set, event streaming disabled");
if (!process.env.ACCOUNT_EXPORT_SERVICE_KEY?.trim())
  console.warn(
    "ACCOUNT_EXPORT_SERVICE_KEY not set, account data exports disabled",
  );
if (!MEILISEARCH_URL) console.warn("MEILISEARCH_URL not set, search disabled");
if (!S3_BUCKET)
  console.warn(
    "S3_BUCKET not set, attachment uploads use the noop storage provider (files are not persisted)",
  );
if (!isEmbeddingEnabled)
  console.warn(
    "SYNAPSE_BASE_URL/SYNAPSE_API_URL/SYNAPSE_GATEWAY_SECRET not set, AI triage (semantic dedupe/clustering) disabled (lexical fallback)",
  );
if (!isEmailIngestionEnabled)
  console.warn(
    "HERALD_WEBHOOK_SECRET / INBOUND_EMAIL_DOMAIN not set, inbound email ingestion disabled",
  );
if (!SAY_LESS_URL)
  console.warn("SAY_LESS_URL not set, content moderation disabled");
else if (!SAY_LESS_API_KEY)
  console.warn(
    "SAY_LESS_API_KEY not set, moderation checks are sent to Say Less without a key",
  );
if (!SEE_LESS_API_URL)
  console.warn("SEE_LESS_API_URL not set, image moderation disabled");
if (!isNotificationsEnabled)
  console.warn(
    "HERALD_API_URL / HERALD_API_KEY / HERALD_DEFAULT_FROM not set, email notifications disabled",
  );
