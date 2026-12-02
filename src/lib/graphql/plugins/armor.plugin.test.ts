import { beforeAll, describe, expect, it } from "bun:test";

import { buildSchema, parse, validate } from "graphql";
import { createYoga } from "graphql-yoga";

import type { ValidationRule } from "graphql";

const schema = buildSchema(/* GraphQL */ `
  type Node {
    a: String
    b: String
    c: String
    d: String
    e: String
    f: String
    g: String
    h: String
    child: Node
    children(first: Int): [Node]
  }

  type Query {
    node: Node
  }
`);

const rules: ValidationRule[] = [];

beforeAll(async () => {
  const { default: armorPlugin } = await import("./armor.plugin");

  for (const plugin of armorPlugin) {
    plugin.onValidate?.({
      addValidationRule: (rule: ValidationRule) => rules.push(rule),
    } as never);
  }
});

/** Validate a query against the armor rules, returning its error messages */
const errorsFor = (query: string) => {
  try {
    return validate(schema, parse(query), rules).map((e) => e.message);
  } catch (error) {
    // armor rejects by throwing out of the validation visitor
    return [(error as Error).message];
  }
};

describe("armor limits", () => {
  it("prices a selection written with fragments like the same selection inlined", () => {
    // scores ~2300 when each spread counts as an extra nesting level (over the
    // 1000 limit the test setup pins), and ~640 flattened
    const query = /* GraphQL */ `
      query Fragments {
        node {
          children(first: 10) {
            ...Outer
          }
        }
      }
      fragment Outer on Node {
        a b c d e f g h
        child {
          ...Inner
        }
      }
      fragment Inner on Node {
        a b c d e f g h
      }
    `;

    expect(errorsFor(query)).toEqual([]);
  });

  it("measures depth through fragments like the same selection inlined", () => {
    // five levels of real nesting; each spread used to add a level, which put
    // this at 11, over the depth limit of 10
    const query = /* GraphQL */ `
      query Deep {
        node { ...L1 }
      }
      fragment L1 on Node { child { ...L2 } }
      fragment L2 on Node { child { ...L3 } }
      fragment L3 on Node { child { ...L4 } }
      fragment L4 on Node { child { ...L5 } }
      fragment L5 on Node { a }
    `;

    expect(errorsFor(query)).toEqual([]);
  });

  it("still rejects a query whose real cost is over the limit", async () => {
    // cost is priced at execution, where variables are known, so run it
    const { default: armorPlugin } = await import("./armor.plugin");
    const yoga = createYoga({ schema, plugins: armorPlugin });
    const response = await yoga.fetch("http://localhost/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query:
          "{ node { children(first: 100) { a b c children(first: 100) { a b c children(first: 100) { a b c } } } } }",
      }),
    });
    const body = (await response.json()) as {
      errors?: { message: string }[];
    };

    expect(body.errors?.[0]?.message).toContain("Query Cost limit");
  });

  it("still rejects a query whose real depth is over the limit", () => {
    const errors = errorsFor(
      "{ node { child { child { child { child { child { child { child { child { child { child { a } } } } } } } } } } } }",
    );

    expect(errors.some((m) => m.includes("Query depth limit"))).toBe(true);
  });
});

describe("armor rejections over HTTP", () => {
  it("reach the client as the readable limit error, not a masked 500", async () => {
    // armor throws a GraphQLError, which the server only passes through when
    // it comes from the server's own graphql copy
    const { default: armorPlugin } = await import("./armor.plugin");
    const yoga = createYoga({ schema, plugins: armorPlugin });

    const response = await yoga.fetch("http://localhost/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query:
          "{ node { children(first: 100) { a b c children(first: 100) { a b c children(first: 100) { a b c } } } } }",
      }),
    });
    const body = (await response.json()) as {
      errors?: { message: string }[];
    };

    // a client error, so clients do not retry it
    expect(response.status).toBe(400);
    expect(body.errors?.[0]?.message).toContain("Query Cost limit");
  });
});
