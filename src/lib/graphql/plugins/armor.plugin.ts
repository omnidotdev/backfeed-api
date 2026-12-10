import { createArmorPlugins } from "@omnidotdev/providers/graphql";
import { GRAPHQL_MAX_COMPLEXITY_COST, isProdEnv } from "lib/config/env.config";

/**
 * Cost limit used when GRAPHQL_MAX_COMPLEXITY_COST is unset or malformed, so
 * the limit fails closed instead of letting every query through. Lists are
 * priced at the rows they read (`first`/`last`, or the default page size of 100
 * when left out). This sits 25% over the costliest operation backfeed-api's
 * clients send at full pages (Projects, ~325,438). Three nested lists of 100
 * are refused
 */
const DEFAULT_MAX_COST = 410_000;

/**
 * Resolve the cost limit from the raw env value, falling back to the default
 * for a missing, non-numeric, or non-positive value
 */
const resolveMaxCost = (raw: string | number | undefined): number => {
  const parsed = raw === undefined || raw === "" ? Number.NaN : Number(raw);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_COST;
};

/**
 * GraphQL Armor security plugins.
 * @see https://github.com/escape-technologies/graphql-armor
 */
const armorPlugin = createArmorPlugins({
  maxCost: resolveMaxCost(GRAPHQL_MAX_COMPLEXITY_COST),
  blockFieldSuggestions: isProdEnv,
});

export default armorPlugin;
