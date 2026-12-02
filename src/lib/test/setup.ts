/**
 * Global test setup, preloaded by `bun test` (see bunfig.toml).
 * Pins config the app reads once at import, so every test file sees the same
 * values no matter which file happens to import the config first
 */

// GraphQL cost limit, so the armor tests exercise a real ceiling (unset, the
// limit is NaN and every query passes)
process.env.GRAPHQL_MAX_COMPLEXITY_COST ??= "1000";
