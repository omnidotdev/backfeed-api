import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { computeQueryCost } from "@omnidotdev/providers/graphql";
import {
  buildSchema,
  getNamedType,
  isInterfaceType,
  isObjectType,
  parse,
  print,
} from "graphql";
import { createYoga } from "graphql-yoga";

import armorPlugin from "./armor.plugin";

import type { Plugin } from "graphql-yoga";

/**
 * The page size and cost limits, run against this API's real schema. A probe
 * plugin stops each accepted operation before it reaches the database and
 * hands back the document that would have run, so these need no database
 */
const schema = buildSchema(
  readFileSync(
    join(import.meta.dir, "../../../generated/graphql/schema.graphql"),
    "utf8",
  ),
);

const probe: Plugin = {
  onExecute({ args, setResultAndStopExecution }) {
    setResultAndStopExecution({ data: { executed: print(args.document) } });
  },
};

const yoga = createYoga({
  schema,
  plugins: [...armorPlugin, probe],
  maskedErrors: false,
});

type Body = {
  data?: { executed?: string };
  errors?: {
    message: string;
    extensions?: { code?: string; maxCost?: number };
  }[];
};

const run = async (query: string, variables?: Record<string, unknown>) => {
  const res = await yoga.fetch("http://localhost/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });

  return (await res.json()) as Body;
};

type Hop = { field: string; node: string };

/** Paginated connection fields of a type, as `{ field, node type }` */
const connectionsOf = (typeName: string): Hop[] => {
  const type = schema.getType(typeName);
  if (!isObjectType(type) && !isInterfaceType(type)) return [];

  return Object.values(type.getFields()).flatMap((field) => {
    if (!field.args.some((a) => a.name === "first")) return [];
    const connection = getNamedType(field.type);
    if (!isObjectType(connection)) return [];
    const nodes = connection.getFields().nodes;
    if (!nodes) return [];
    // only fields that need no other required argument
    if (field.args.some((a) => a.type.toString().endsWith("!"))) return [];
    return [{ field: field.name, node: getNamedType(nodes.type).name }];
  });
};

/**
 * The closest type holding a paginated list, and the object fields leading to
 * it from Query (an API may expose its lists only under, say, `observer`)
 */
const findRoot = (): { path: string[]; type: string } | undefined => {
  const queue: Array<{ path: string[]; type: string }> = [
    { path: [], type: "Query" },
  ];

  while (queue.length) {
    const { path, type: typeName } = queue.shift()!;
    if (connectionsOf(typeName).length) return { path, type: typeName };
    if (path.length === 2) continue;

    const type = schema.getType(typeName);
    if (!isObjectType(type)) continue;

    for (const field of Object.values(type.getFields())) {
      const target = getNamedType(field.type);
      if (field.args.some((a) => a.type.toString().endsWith("!"))) continue;
      if (!isObjectType(target) || target.name === typeName) continue;
      queue.push({ path: [...path, field.name], type: target.name });
    }
  }

  return undefined;
};

const root = findRoot();

/** A selection nested under the fields leading to the root */
const under = (selection: string) =>
  (root?.path ?? []).reduceRight(
    (inner, field) => `${field} { ${inner} }`,
    selection,
  );

/** Longest chain of nested connections from the root, up to `depth` */
const findChain = (depth: number): Hop[] => {
  let best: Hop[] = [];
  const walk = (typeName: string, chain: Hop[]) => {
    if (chain.length > best.length) best = chain;
    if (chain.length === depth) return;
    for (const hop of connectionsOf(typeName)) walk(hop.node, [...chain, hop]);
  };

  if (root) walk(root.type, []);

  return best;
};

/** Up to three scalar fields of a type that take no arguments */
const scalarsOf = (typeName: string) => {
  const type = schema.getType(typeName);
  if (!isObjectType(type)) return "";

  return Object.values(type.getFields())
    .filter((f) => !f.args.length && !isObjectType(getNamedType(f.type)))
    .slice(0, 3)
    .map((f) => f.name)
    .join(" ");
};

/**
 * Nest a chain into one query, each level paged by its own variable, repeated
 * under `aliases` aliases so a shallow schema still adds up to a costly query
 */
const nestedQuery = (chain: Hop[], aliases: number) => {
  let selection = "";
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const hop = chain[i]!;
    selection = `${hop.field}(first: $n${i}) { nodes { __typename ${scalarsOf(hop.node)} ${selection} } }`;
  }
  const repeated = Array.from(
    { length: aliases },
    (_, i) => `a${i}: ${selection}`,
  );
  const variables = chain.map((_, i) => `$n${i}: Int`).join(", ");
  return `query Nested(${variables}) { ${under(repeated.join(" "))} }`;
};

const top = root ? connectionsOf(root.type)[0] : undefined;

describe("page size limits", () => {
  test("the schema has a paginated list to test with", () => {
    expect(top).toBeDefined();
  });

  test("refuses a first over 100 written inline", async () => {
    const body = await run(
      `{ ${under(`${top!.field}(first: 101) { totalCount }`)} }`,
    );

    expect(body.errors?.[0]?.extensions?.code).toBe("PAGE_SIZE_LIMIT");
    expect(body.data?.executed).toBeUndefined();
  });

  test("refuses a first over 100 passed as a variable", async () => {
    const body = await run(
      `query Q($n: Int) { ${under(`${top!.field}(first: $n) { totalCount }`)} }`,
      { n: 100_000 },
    );

    expect(body.errors?.[0]?.extensions?.code).toBe("PAGE_SIZE_LIMIT");
  });

  test("applies the default page size when first is left out", async () => {
    const body = await run(
      `{ ${under(`${top!.field} { nodes { __typename } }`)} }`,
    );

    expect(body.errors).toBeUndefined();
    expect(body.data?.executed).toContain(`${top!.field}(first: 100)`);
  });

  test("keeps a first within the max", async () => {
    const body = await run(
      `query Q($n: Int) { ${under(`${top!.field}(first: $n) { nodes { __typename } }`)} }`,
      { n: 10 },
    );

    expect(body.errors).toBeUndefined();
    expect(body.data?.executed).toContain(`${top!.field}(first: $n)`);
  });
});

describe("cost limit", () => {
  const chain = findChain(3);

  test("prices a first passed as a variable at the value sent", async () => {
    const ones = Object.fromEntries(chain.map((_, i) => [`n${i}`, 1]));
    const hundreds = Object.fromEntries(chain.map((_, i) => [`n${i}`, 100]));

    // the configured limit, read off the refusal of the widest such query
    const widest = await run(nestedQuery(chain, 14), hundreds);
    const maxCost = widest.errors?.[0]?.extensions?.maxCost ?? 0;

    expect(maxCost).toBeGreaterThan(0);

    // the fewest aliases whose full pages cost more than the limit
    const single =
      computeQueryCost(parse(nestedQuery(chain, 1)), {
        schema,
        variables: hundreds,
      }) ?? 0;
    const query = nestedQuery(
      chain,
      Math.min(14, Math.floor(maxCost / single) + 1),
    );

    // the same document is cheap with small pages and refused with full ones
    expect((await run(query, ones)).errors).toBeUndefined();
    expect((await run(query, hundreds)).errors?.[0]?.extensions?.code).toBe(
      "QUERY_COST_LIMIT",
    );
  });
});
