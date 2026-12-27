import type { KnipConfig } from "knip";

/**
 * Knip configuration.
 * @see https://knip.dev/overview/configuration
 */
const knipConfig: KnipConfig = {
  // Test files are entry points (the suite is run via `bun test`, which knip
  // does not auto-detect), so their imports count as used
  // the test setup is preloaded via bunfig.toml
  entry: [
    "src/**/*.test.ts",
    "src/lib/test/setup.ts",
    // preloaded by path into the server under test
    "src/lib/test/util/failingField.ts",
  ],
  ignore: [
    // ODK code generation config
    "odk.config.ts",
    "**/generated/**",
    "src/lib/config/drizzle.config.ts",
    "src/scripts/**",
    "src/jobs/**",
    "src/lib/db/db.ts",
    "src/lib/config/env.config.ts",
    "src/lib/authz/**",
    // Instrumentation loaded via --import flag at runtime
    "src/instrumentation.ts",
  ],
  ignoreDependencies: [
    // Used by db:* scripts (knip doesn't resolve binaries in all script entries)
    "drizzle-kit",
    // OpenTelemetry deps used by instrumentation.ts (loaded via --import)
    "@opentelemetry/auto-instrumentations-node",
    "@opentelemetry/exporter-logs-otlp-http",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/sdk-node",
    "@opentelemetry/semantic-conventions",
  ],
  tags: ["-knipignore"],
};

export default knipConfig;
