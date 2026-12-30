import { readFileSync } from "node:fs";

import { cors } from "@elysiajs/cors";
import { yoga } from "@elysiajs/graphql-yoga";
import { useOpenTelemetry } from "@envelop/opentelemetry";
import { useParserCache } from "@envelop/parser-cache";
import { useValidationCache } from "@envelop/validation-cache";
import { useDisableIntrospection } from "@graphql-yoga/plugin-disable-introspection";
import { trace } from "@opentelemetry/api";
import { Elysia } from "elysia";
import { schema } from "generated/graphql/schema.executable";
import { useGrafast } from "grafast/envelop";
import { createAccountExportRoutes } from "lib/accountExport/accountExport.route";
import { startWardenSyncPoller, stopWardenSyncPoller } from "lib/authz";
import {
  startWardenReconciler,
  stopWardenReconciler,
} from "lib/authz/reconciler";
import { createAuthzRoutes } from "lib/authz/routes";
import appConfig from "lib/config/app.config";
import {
  AUTHZ_API_URL,
  AUTHZ_SERVICE_KEY,
  CORS_ALLOWED_ORIGINS,
  PORT,
  accountExportServiceKey,
  isDevEnv,
  isProdEnv,
} from "lib/config/env.config";
import { dbPool } from "lib/db/db";
import entitlementsWebhook from "lib/entitlements/webhooks";
import errorHandler from "lib/errors/errorHandler";
import emailWebhook from "lib/feedback/email.webhook";
import intakeRoutes from "lib/feedback/intake.route";
import createGraphqlContext from "lib/graphql/createGraphqlContext";
import {
  armorPlugin,
  authenticationPlugin,
  organizationsPlugin,
  useSafeQueryErrors,
} from "lib/graphql/plugins";
import idpWebhook from "lib/idp/webhooks";
import safeYogaLogger from "lib/logging/safeYogaLogger";
import attachmentServeRoutes from "lib/media/serve.route";
import attachmentUploadRoutes from "lib/media/upload.route";
import { createRateLimit } from "lib/middleware/rateLimit";
import {
  SEARCH_RECONCILE_INTERVAL_MS,
  initializeSearchIndexes,
  reconcileSearchIndex,
  search,
} from "lib/search";

const commit = (() => {
  try {
    return readFileSync("/app/.git-sha", "utf-8").trim();
  } catch {
    return "unknown";
  }
})();

// TODO run on Bun runtime instead of Node, track https://github.com/oven-sh/bun/issues/11785

/** Health check timeout in milliseconds */
const HEALTH_CHECK_TIMEOUT_MS = 5000;

/**
 * Verify PDP (authorization service) is healthy before starting.
 * Fails startup if authz is enabled but PDP is unavailable.
 */
async function verifyPdpHealth(): Promise<void> {
  if (!AUTHZ_API_URL) {
    console.log("[AuthZ] Disabled or not configured, skipping health check");
    return;
  }

  try {
    const response = await fetch(`${AUTHZ_API_URL}/health`, {
      signal: AbortSignal.timeout(HEALTH_CHECK_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`PDP health check failed: ${response.status}`);
    }

    console.log("[AuthZ] PDP health check passed");
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unknown error during health check";
    console.error(`[AuthZ] PDP health check failed: ${message}`);
    throw new Error(`PDP unavailable: ${message}`);
  }
}

/**
 * Start the Elysia server with preflight checks.
 */
async function startServer(): Promise<void> {
  // Preflight: verify external dependencies
  await verifyPdpHealth();

  /**
   * Elysia server.
   */
  const app = new Elysia({
    ...(isDevEnv && {
      serve: {
        // https://elysiajs.com/patterns/configuration#serve-tls
        // https://bun.sh/guides/http/tls
        tls: {
          certFile: "cert.pem",
          keyFile: "key.pem",
        },
      },
    }),
  })
    // Generic answer to unexpected errors, ahead of the rate limiter and routes
    .use(errorHandler)
    .onAfterHandle(({ set }) => {
      set.headers["X-Content-Type-Options"] = "nosniff";
      set.headers["X-Frame-Options"] = "DENY";
      set.headers["X-XSS-Protection"] = "1; mode=block";
      set.headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    })
    .get("/health", () => ({ status: "ok", commit }))
    .use(createRateLimit())
    // Answers any origin, so it goes ahead of the CORS plugin
    .use(intakeRoutes)
    .use(
      cors({
        origin: CORS_ALLOWED_ORIGINS!.split(","),
        methods: ["GET", "POST", "OPTIONS"],
      }),
    )
    // Tuple export for Warden rebuilds: the authz service key only
    .use(createAuthzRoutes({ serviceKey: AUTHZ_SERVICE_KEY }))
    // "Download your data": Gatekeeper's service key only, never a user token
    .use(
      createAccountExportRoutes({
        serviceKey: accountExportServiceKey,
        db: dbPool,
      }),
    )
    .use(entitlementsWebhook)
    .use(idpWebhook)
    .use(emailWebhook)
    .use(attachmentUploadRoutes)
    .use(attachmentServeRoutes)
    .use(
      yoga({
        schema,
        context: createGraphqlContext,
        // only enable web UIs in development
        graphiql: isDevEnv,
        // without the messages of the errors it masks
        logging: safeYogaLogger,
        plugins: [
          ...armorPlugin,
          authenticationPlugin,
          // organizations plugin must run after authentication to access observer
          organizationsPlugin,
          // Grafast's `useMoreDetailedErrors` stays out: it turns every error
          // into a plain object before Yoga masks it, so even errors meant for
          // the user (such as CONTENT_REFUSED) were masked
          // disable GraphQL schema introspection in production to mitigate reverse engineering
          isProdEnv && useDisableIntrospection(),
          // before the trace records errors
          isProdEnv && useSafeQueryErrors(),
          isProdEnv &&
            // Record operation names and timing only: variables, results, the
            // document, and resolver args carry secrets and personal data. The global
            // provider is passed so spans never fall back to the plugin's console
            // exporter, which prints them into the logs
            useOpenTelemetry(
              {
                variables: false,
                result: false,
                document: false,
                resolvers: false,
              },
              trace.getTracerProvider(),
            ),
          // parser and validation caches recommended for Grafast (https://grafast.org/grafast/servers#envelop)
          useParserCache(),
          useValidationCache(),
          useGrafast(),
        ],
      }),
    )
    .listen(PORT);

  // Initialize search indexes if search is enabled, then reconcile (self-heal)
  // the index from the database on boot and periodically thereafter so any
  // documents dropped by best-effort indexing are restored.
  if (search) {
    initializeSearchIndexes()
      .then(() => reconcileSearchIndex())
      .catch((err) => {
        console.error("[Search] Failed to initialize/reconcile indexes:", err);
      });
    setInterval(() => {
      reconcileSearchIndex().catch((err) => {
        console.error("[Search] Periodic reconcile failed:", err);
      });
    }, SEARCH_RECONCILE_INTERVAL_MS).unref();
  }

  // Start the Warden sync queue poller for retrying failed authz tuple operations
  startWardenSyncPoller();

  // Start the periodic add-only project tuple drift reconciler
  startWardenReconciler();

  console.log(
    `🦊 ${appConfig.name} Elysia server running at ${app.server?.url.toString().slice(0, -1)}`,
  );

  console.log(
    `🧘 ${appConfig.name} GraphQL Yoga API running at ${app.server?.url}graphql`,
  );

  const shutdown = async (signal: string) => {
    console.log(`[Server] Received ${signal}, shutting down...`);
    stopWardenSyncPoller();
    stopWardenReconciler();
    app.stop();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

// Start the server
startServer().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
